struct Node {
  int value;
  Node* next;
};

void append(Node*& head, int value);
int count(const Node* head);
